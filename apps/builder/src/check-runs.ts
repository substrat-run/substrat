/**
 * A platform build reported to GitHub as check runs (#2957).
 *
 * A build with no Actions run shows nothing on GitHub: no status on the pull request, nothing a
 * branch rule can require. This reports an eligible build as one check run per stage
 * (`CHECK_RUN_STAGES`): `substrat/build` for the release as a whole, and `substrat/typecheck` and
 * `substrat/test` for the project's own scripts once they ran (#2956).
 *
 * What it reports is mapped from the build's own record (build-log.ts), so the check follows the
 * record and nothing else. Three rules hold the mapping:
 *
 * - **A summary is the platform's sentence, never a command's output.** A check on a public
 *   repository is read by anyone, and a failed command's `detail` carries what the tenant's code
 *   printed (`checkedExec`). Summaries are built from the step names the agent writes, the build's
 *   id, a script's name and exit code, and the published version. The output a stage kept goes in
 *   `logTail`, which the control plane writes to `output.text` for a private repository only.
 * - **A project check is reported only once it ran.** The record keeps a command once it returns,
 *   so a script still running is not in it; and one that never ran (not declared, not opted into, or
 *   after an earlier one failed) is never reported, so a branch rule requiring it keeps waiting
 *   rather than reading a skip as a pass.
 * - **`build` is the release.** It is in progress until the record ends, and fails when anything
 *   stops the release, a project check included.
 *
 * Which builds are eligible is the agent's to decide (agent.ts): an accepted build of a pinned
 * revision of a `github` project, with the reporter switched on. Its commit is then a commit of the
 * repository the checks are written to.
 *
 * Delivery is an outbox in the agent's storage, flushed from the alarm, bounded in tries. Each send
 * carries the state mapped from the record at that moment, and the control plane writes it as an
 * upsert keyed by `<buildId>:<stage>`, so a repeat after a lost answer updates the run the first
 * created rather than adding a second.
 */
import { CHECK_RUN_TEXT_MAX, checkRunExternalId, type CheckRunStage, type GithubCheckRunReport, type GithubCheckRunsAnswer, type GithubCheckRunsRequest, type ProjectRepository } from '@substrat-run/contracts';
import type { BuildCommand, BuildRecord } from './build-log.js';
import { interruptionOf } from './build-log.js';
import { checkScriptOf } from './project-checks.js';

/** The step whose commands are the project's own checks (agent.ts, `#build`). */
export const CHECKS_STEP = "run the project's checks";

/** Where a build's checks are written: the connected repository, and the commit the build pinned. */
export interface CheckRunTarget {
	tenantId: string;
	owner: string;
	repo: string;
	headSha: string;
}

/** The builder's switch: reports are sent only where it is set to this. Off by default. */
export const CHECK_RUNS_ON = 'on';

/**
 * Where an accepted build's checks are written, or null when it is not reported: the switch is off,
 * the build is of submitted source (its commit is a snapshot, not the repository's), or the
 * project's repository is not on GitHub.
 */
export function checkRunTarget(opts: {
	enabled: string | undefined;
	tenantId: string;
	revision: string | undefined;
	submitted: boolean;
	repository: ProjectRepository | undefined;
}): CheckRunTarget | null {
	if (opts.enabled !== CHECK_RUNS_ON || opts.submitted || !opts.revision || !opts.tenantId) return null;
	if (opts.repository?.kind !== 'github') return null;
	return { tenantId: opts.tenantId, owner: opts.repository.owner, repo: opts.repository.repo, headSha: opts.revision };
}

/** A send the control plane refused for good (no connection, not configured): dropped, not tried again. */
export class CheckRunsRefused extends Error {}

const tail = (s: string, n: number): string => (s.length > n ? `…${s.slice(-(n - 1))}` : s);
const joined = (commands: readonly BuildCommand[]): string | undefined => {
	const kept = commands.map((c) => c.output).filter((o): o is string => Boolean(o)).join('\n');
	return kept ? tail(kept, CHECK_RUN_TEXT_MAX) : undefined;
};
const at = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString();

/** The project check scripts a check run is reported for, and the stage each is. */
const SCRIPT_STAGES: Readonly<Record<string, CheckRunStage>> = { typecheck: 'typecheck', test: 'test' };

/** The `build` stage: the release as a whole, following the record's outcome. */
function buildRun(record: BuildRecord, now: Date): GithubCheckRunReport {
	const id = record.buildId;
	const startedAt = record.steps[0]?.startedAt;
	const step = record.steps.at(-1)?.step;
	const base = { stage: 'build' as const, externalId: checkRunExternalId(id, 'build'), ...(startedAt ? { startedAt } : {}) };
	const kept = joined(record.steps.filter((s) => s.step !== CHECKS_STEP).flatMap((s) => s.commands));
	const logTail = kept ? { logTail: kept } : {};
	if (record.outcome === 'building') {
		return { ...base, status: 'in_progress', title: 'Building', summary: `Platform build ${id} is running${step ? `, at the step "${step}"` : ''}.` };
	}
	const completedAt = now.toISOString();
	if (record.outcome === 'built') {
		const published = record.published
			? ` and published it as version ${record.published.versionId} (${record.published.admission})`
			: '';
		return { ...base, status: 'completed', conclusion: 'success', completedAt, title: 'Built', summary: `Platform build ${id} built this commit${published}.`, ...logTail };
	}
	if (record.outcome === 'interrupted') {
		return { ...base, status: 'completed', conclusion: 'failure', completedAt, title: 'Interrupted', summary: `Platform build ${id} stopped before it finished${step ? `, at the step "${step}"` : ''}, and was not started again.`, ...logTail };
	}
	const failedCheck = lastChecks(record).find((c) => c.command.exitCode !== 0);
	const why = failedCheck
		? `the project's \`${failedCheck.script}\` script failed (exit ${failedCheck.command.exitCode}), so the release was stopped`
		: `it stopped${step ? ` at the step "${step}"` : ''}`;
	return { ...base, status: 'completed', conclusion: 'failure', completedAt, title: 'Failed', summary: `Platform build ${id} did not release this commit: ${why}. The build's own record names the cause.`, ...logTail };
}

/** The checks the record ran, each with its script and when it started; a restarted build's last run of each. */
function lastChecks(record: BuildRecord): Array<{ script: string; command: BuildCommand; startedAt: string }> {
	const byScript = new Map<string, { script: string; command: BuildCommand; startedAt: string }>();
	for (const step of record.steps) {
		if (step.step !== CHECKS_STEP) continue;
		let elapsed = 0;
		for (const command of step.commands) {
			const script = checkScriptOf(command.command);
			if (script) byScript.set(script, { script, command, startedAt: at(step.startedAt, elapsed) });
			elapsed += command.ms;
		}
	}
	return [...byScript.values()];
}

/**
 * The check runs a build's record maps to, `build` first: what is reported for it now. Pure, so
 * the mapping is tested without GitHub or the agent.
 */
export function checkRunReports(record: BuildRecord, now: Date): GithubCheckRunReport[] {
	const runs: GithubCheckRunReport[] = [buildRun(record, now)];
	for (const { script, command, startedAt } of lastChecks(record)) {
		const stage = SCRIPT_STAGES[script];
		if (!stage) continue;
		const passed = command.exitCode === 0;
		runs.push({
			stage,
			externalId: checkRunExternalId(record.buildId, stage),
			status: 'completed',
			conclusion: passed ? 'success' : 'failure',
			startedAt,
			completedAt: at(startedAt, command.ms),
			title: passed ? 'Passed' : 'Failed',
			summary: passed
				? `The project's \`${script}\` script passed in platform build ${record.buildId}.`
				: `The project's \`${script}\` script failed in platform build ${record.buildId} (exit ${command.exitCode}). A check that needs a secret or a service cannot pass in the platform build, which holds no credentials.`,
			...(command.output ? { logTail: tail(command.output, CHECK_RUN_TEXT_MAX) } : {}),
		});
	}
	return runs;
}

/** Storage key of one build's pending report. */
export const CHECK_RUNS_PREFIX = 'check-runs:';
/** Sends of one state, the first included, before that state is given up: a start that runs out still leaves the end its own tries. */
export const CHECK_RUN_TRIES = 5;
/** How long after it was queued a report is still sent: past an accepted build's own two hours. */
export const CHECK_RUN_EXPIRY_MS = 3 * 60 * 60_000;

export interface PendingCheckRuns {
	buildId: string;
	target: CheckRunTarget;
	/** Epoch ms. */
	queuedAt: number;
	/** Failed sends of the state not yet delivered. */
	tries: number;
	/** The record's outcome as last delivered: a `building` one is not sent again until the record ends. */
	delivered?: BuildRecord['outcome'];
}

/** The slice of Durable Object storage the outbox needs. */
export interface CheckRunStorage {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(key: string): Promise<boolean>;
	list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface CheckRunReporterOptions {
	/** Sends one request to the control plane; a throw is a send to try again. */
	send(request: GithubCheckRunsRequest): Promise<GithubCheckRunsAnswer>;
	/** The build's record, or undefined when the agent keeps none. */
	record(buildId: string): Promise<BuildRecord | undefined>;
	tries?: number;
	expiryMs?: number;
	now?: () => number;
}

export class CheckRunReporter {
	/** Flushes run one at a time, so an older state is never written after a newer one. */
	#flushing: Promise<boolean> = Promise.resolve(false);
	readonly #tries: number;
	readonly #expiryMs: number;
	readonly #now: () => number;

	constructor(private readonly storage: CheckRunStorage, private readonly opts: CheckRunReporterOptions) {
		this.#tries = opts.tries ?? CHECK_RUN_TRIES;
		this.#expiryMs = opts.expiryMs ?? CHECK_RUN_EXPIRY_MS;
		this.#now = opts.now ?? Date.now;
	}

	/** Queues a build's checks. A build already queued keeps its entry: its state is read at each send. */
	async queue(buildId: string, target: CheckRunTarget): Promise<void> {
		const key = `${CHECK_RUNS_PREFIX}${buildId}`;
		if (await this.storage.get(key)) return;
		await this.storage.put(key, { buildId, target, queuedAt: this.#now(), tries: 0 } satisfies PendingCheckRuns);
	}

	/**
	 * Sends what is due, and answers whether anything is left that the alarm must come back for: a
	 * failed send to try again. A `building` state already delivered waits for the record to end,
	 * which the accepted build's own alarm covers. Never throws: a report must not fail a build.
	 */
	flush(): Promise<boolean> {
		const next = this.#flushing.then(() => this.#flush(), () => this.#flush());
		this.#flushing = next.catch(() => false);
		return this.#flushing;
	}

	async #flush(): Promise<boolean> {
		let retry = false;
		for (const pending of (await this.storage.list<PendingCheckRuns>({ prefix: CHECK_RUNS_PREFIX })).values()) {
			const key = `${CHECK_RUNS_PREFIX}${pending.buildId}`;
			try {
				const record = await this.opts.record(pending.buildId);
				if (!record || this.#now() - pending.queuedAt > this.#expiryMs) {
					console.error('source.build.checks.dropped', { buildId: pending.buildId, reason: record ? 'expired' : 'no record' });
					await this.storage.delete(key);
					continue;
				}
				if (record.outcome === 'building' && pending.delivered === 'building') continue;
				let answer: GithubCheckRunsAnswer;
				try {
					answer = await this.opts.send({ ...pending.target, runs: checkRunReports(record, new Date(this.#now())) });
				} catch (error) {
					if (error instanceof CheckRunsRefused) {
						console.warn('source.build.checks.refused', { buildId: pending.buildId, cause: error.message });
						await this.storage.delete(key);
						continue;
					}
					const tries = pending.tries + 1;
					if (tries >= this.#tries && record.outcome === 'building') {
						// Only the start is given up: the entry waits for the record to end, whose state
						// gets tries of its own. The expiry still bounds it.
						console.error('source.build.checks.start_given_up', { buildId: pending.buildId, tries, cause: interruptionOf(error) });
						await this.storage.put(key, { ...pending, tries: 0, delivered: 'building' });
					} else if (tries >= this.#tries) {
						console.error('source.build.checks.given_up', { buildId: pending.buildId, tries, cause: interruptionOf(error) });
						await this.storage.delete(key);
					} else {
						console.error('source.build.checks.retry', { buildId: pending.buildId, tries, cause: interruptionOf(error) });
						await this.storage.put(key, { ...pending, tries });
						retry = true;
					}
					continue;
				}
				if (answer.outcome === 'needs-permission') {
					// Retrying cannot fix it until the tenant re-approves the App: said once, then dropped.
					console.warn('source.build.checks.needs_permission', { buildId: pending.buildId, repository: `${pending.target.owner}/${pending.target.repo}`, detail: answer.detail });
					await this.storage.delete(key);
					continue;
				}
				if (record.outcome === 'building') await this.storage.put(key, { ...pending, tries: 0, delivered: 'building' });
				else await this.storage.delete(key);
			} catch (error) {
				// Storage itself threw: the entry stays, and the next flush tries it again.
				console.error('source.build.checks.flush_failed', { buildId: pending.buildId, cause: interruptionOf(error) }, error);
				retry = true;
			}
		}
		return retry;
	}
}

/**
 * A platform build reported to GitHub as check runs (#2957): what a build's record maps to, which
 * builds are reported, and how the outbox sends, repeats and gives up. GitHub and the control plane
 * are a stubbed `send`; the control plane's half is driven in apps/control-plane's suite.
 */
import { describe, expect, it } from 'vitest';
import { githubCheckRunReport, type GithubCheckRunsAnswer, type GithubCheckRunsRequest } from '@substrat-run/contracts';
import type { BuildRecord } from '../src/build-log.js';
import { CHECK_RUNS_PREFIX, CHECKS_STEP, CheckRunReporter, CheckRunsRefused, checkRunReports, checkRunTarget, type CheckRunStorage, type PendingCheckRuns } from '../src/check-runs.js';
import { checkCommand, checkScriptOf } from '../src/project-checks.js';

const now = new Date('2026-12-02T10:10:00.000Z');
const sha = 'c'.repeat(40);
const target = { tenantId: 'tenant-a', owner: 'acme', repo: 'garden', headSha: sha };
/** What a failing test printed: it must never reach a summary. */
const SECRET = 'AWS_SECRET=hunter2 printed by the tenant’s test';

const check = (script: string, exitCode: number, ms = 2000, output?: string) => ({ command: checkCommand('/build/source', script, 300_000), exitCode, ms, ...(output ? { output } : {}) });

function record(over: Partial<BuildRecord> = {}): BuildRecord {
	return {
		buildId: 'B1',
		slug: 'acme/garden',
		outcome: 'building',
		steps: [
			{ step: 'accepted', startedAt: '2026-12-02T10:00:00.000Z', commands: [] },
			{ step: 'install and build', startedAt: '2026-12-02T10:01:00.000Z', commands: [{ command: 'su … build', exitCode: 0, ms: 60_000, output: 'built 12 packages' }] },
		],
		...over,
	};
}

const withChecks = (...commands: ReturnType<typeof check>[]): BuildRecord['steps'] => [
	...record().steps,
	{ step: CHECKS_STEP, startedAt: '2026-12-02T10:02:00.000Z', commands: [{ command: 'chown root …', exitCode: 0, ms: 100 }, ...commands] },
];

describe('a build record as check runs', () => {
	it('a running build is one in-progress build check, naming its step and nothing it printed', () => {
		const runs = checkRunReports(record(), now);
		expect(runs).toEqual([{
			stage: 'build', externalId: 'B1:build', status: 'in_progress', startedAt: '2026-12-02T10:00:00.000Z',
			title: 'Building', summary: 'Platform build B1 is running, at the step "install and build".',
		}]);
		for (const run of runs) githubCheckRunReport.parse(run);
	});

	it('a published build passes, and each project check that ran is its own run with its own output', () => {
		const runs = checkRunReports(record({
			outcome: 'built',
			published: { versionId: 'v-1', admission: 'admitted' },
			steps: withChecks(check('typecheck', 0, 3000, 'tsc ok'), check('test', 0, 5000, '12 passed'), check('lint:boundaries', 0)),
		}), now);
		expect(runs.map((r) => [r.stage, r.status, r.conclusion, r.summary])).toEqual([
			['build', 'completed', 'success', 'Platform build B1 built this commit and published it as version v-1 (admitted).'],
			['typecheck', 'completed', 'success', "The project's `typecheck` script passed in platform build B1."],
			['test', 'completed', 'success', "The project's `test` script passed in platform build B1."],
		]);
		// Each check's time is placed after the commands before it in the step.
		expect(runs[2]).toMatchObject({ startedAt: '2026-12-02T10:02:03.100Z', completedAt: '2026-12-02T10:02:08.100Z', logTail: '12 passed' });
		// The build's own output leaves the checks' out.
		expect(runs[0]!.logTail).toBe('built 12 packages');
		for (const run of runs) githubCheckRunReport.parse(run);
	});

	it('a failed check fails it and the build; what it printed is only in the log tail, never in a summary or title', () => {
		const runs = checkRunReports(record({
			outcome: 'failed',
			detail: `the project's \`test\` script failed … --- last build output ---\n${SECRET}`,
			steps: withChecks(check('typecheck', 0), check('test', 1, 4000, SECRET)),
		}), now);
		expect(runs.map((r) => [r.stage, r.conclusion])).toEqual([['build', 'failure'], ['typecheck', 'success'], ['test', 'failure']]);
		expect(runs[0]!.summary).toBe("Platform build B1 did not release this commit: the project's `test` script failed (exit 1), so the release was stopped. The build's own record names the cause.");
		for (const run of runs) expect(`${run.title} ${run.summary}`).not.toContain('hunter2');
		expect(runs[2]!.logTail).toBe(SECRET);
	});

	it('a check that never ran is not reported, so a rule requiring it waits rather than reading a pass', () => {
		// The build failed before the checks: only `build` is reported, and it fails.
		const failed = checkRunReports(record({ outcome: 'failed', detail: `command failed: ${SECRET}` }), now);
		expect(failed.map((r) => [r.stage, r.conclusion, r.summary])).toEqual([
			['build', 'failure', 'Platform build B1 did not release this commit: it stopped at the step "install and build". The build\'s own record names the cause.'],
		]);
		// Typecheck failed, so test never ran.
		expect(checkRunReports(record({ outcome: 'failed', steps: withChecks(check('typecheck', 2)) }), now).map((r) => r.stage)).toEqual(['build', 'typecheck']);
	});

	it('an interrupted build fails its check; a restarted build reports the last run of each script', () => {
		expect(checkRunReports(record({ outcome: 'interrupted' }), now)[0]).toMatchObject({ conclusion: 'failure', title: 'Interrupted' });
		const restarted = [...withChecks(check('test', 1)), ...withChecks(check('test', 0))];
		expect(checkRunReports(record({ outcome: 'built', steps: restarted }), now).find((r) => r.stage === 'test')?.conclusion).toBe('success');
	});

	it('reads a recorded check command back as its script, and no other command', () => {
		expect(['typecheck', 'test', 'lint:boundaries'].map((s) => checkScriptOf(checkCommand("/build/it's here", s, 60_000)))).toEqual(['typecheck', 'test', 'lint:boundaries']);
		expect(checkScriptOf('cd /build && pnpm run test')).toBeNull();
	});
});

describe('which builds are reported', () => {
	const github = { kind: 'github' as const, owner: 'acme', repo: 'garden', branch: 'main', directory: '.' };
	const eligible = { enabled: 'on', tenantId: 'tenant-a', revision: sha, submitted: false, repository: github };

	it('a pinned revision of a GitHub project, with the switch on', () => {
		expect(checkRunTarget(eligible)).toEqual(target);
	});

	it.each([
		['the switch is off', { enabled: undefined }],
		['the switch says anything but on', { enabled: 'true' }],
		['the source was submitted, so the commit is a snapshot', { submitted: true }],
		['no revision is pinned', { revision: undefined }],
		['the project is hosted', { repository: { kind: 'artifacts' as const, name: 'p', remote: 'https://a', branch: 'main' } }],
		['the vertical has no project', { repository: undefined }],
	])('none when %s', (_why, over) => {
		expect(checkRunTarget({ ...eligible, ...over })).toBeNull();
	});
});

function memory(): CheckRunStorage & { data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	return {
		data,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key, value) => { data.set(key, structuredClone(value)); },
		delete: async (key) => data.delete(key),
		list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
	};
}

const reported: GithubCheckRunsAnswer = { outcome: 'reported', runs: [{ stage: 'build', id: 7, action: 'created' }] };

function reporter(records: Map<string, BuildRecord>, send: (r: GithubCheckRunsRequest) => Promise<GithubCheckRunsAnswer>, storage = memory()) {
	const sent: GithubCheckRunsRequest[] = [];
	const r = new CheckRunReporter(storage, {
		record: async (id) => records.get(id),
		send: async (request) => { sent.push(request); return send(request); },
		now: () => now.getTime(),
		tries: 3,
	});
	return { r, sent, storage };
}

const pending = (storage: ReturnType<typeof memory>) => storage.data.get(`${CHECK_RUNS_PREFIX}B1`) as PendingCheckRuns | undefined;

describe('the outbox', () => {
	it('sends the start once, waits while the build runs, then sends its end and forgets it', async () => {
		const records = new Map([['B1', record()]]);
		const { r, sent, storage } = reporter(records, async () => reported);
		await r.queue('B1', target);
		await r.queue('B1', target); // A second start of the same build keeps the one entry.
		expect(await r.flush()).toBe(false);
		expect(await r.flush()).toBe(false);
		expect(sent.map((s) => s.runs[0]!.status)).toEqual(['in_progress']);
		expect(pending(storage)).toMatchObject({ delivered: 'building', tries: 0 });

		records.set('B1', record({ outcome: 'built' }));
		await r.flush();
		expect(sent.map((s) => [s.owner, s.repo, s.headSha, s.runs[0]!.status])).toEqual([
			['acme', 'garden', sha, 'in_progress'],
			['acme', 'garden', sha, 'completed'],
		]);
		expect(pending(storage)).toBeUndefined();
	});

	it('a failed send is tried again with the state at that moment, and given up after its tries', async () => {
		const records = new Map([['B1', record()]]);
		let fail = true;
		const { r, sent, storage } = reporter(records, async () => { if (fail) throw new Error('control plane unreachable'); return reported; });
		await r.queue('B1', target);
		expect(await r.flush()).toBe(true);
		expect(pending(storage)?.tries).toBe(1);
		// The build ended meanwhile: the retry carries the end, not the stale start.
		records.set('B1', record({ outcome: 'failed' }));
		fail = false;
		expect(await r.flush()).toBe(false);
		expect(sent.map((s) => s.runs[0]!.status)).toEqual(['in_progress', 'completed']);
		expect(pending(storage)).toBeUndefined();

		// Bounded: three failed sends and the report is dropped.
		fail = true;
		await r.queue('B1', target);
		expect([await r.flush(), await r.flush(), await r.flush()]).toEqual([true, true, false]);
		expect(pending(storage)).toBeUndefined();
	});

	it('a start that runs out of tries gives up the start only, and the end is still sent', async () => {
		const records = new Map([['B1', record()]]);
		let down = true;
		const { r, sent, storage } = reporter(records, async () => { if (down) throw new Error('control plane deploying'); return reported; });
		await r.queue('B1', target);
		expect([await r.flush(), await r.flush(), await r.flush()]).toEqual([true, true, false]);
		// The entry waits for the record to end, with fresh tries, and is not sent meanwhile.
		expect(pending(storage)).toMatchObject({ tries: 0, delivered: 'building' });
		await r.flush();
		expect(sent).toHaveLength(3);

		down = false;
		records.set('B1', record({ outcome: 'built' }));
		await r.flush();
		expect(sent.at(-1)!.runs[0]).toMatchObject({ status: 'completed', conclusion: 'success' });
		expect(pending(storage)).toBeUndefined();
	});

	it('a repeat after a lost answer sends the same external ids, which the control plane upserts', async () => {
		const records = new Map([['B1', record({ outcome: 'built', steps: withChecks(check('test', 0)) })]]);
		let lose = true;
		const { r, sent } = reporter(records, async () => { if (lose) { lose = false; throw new Error('answer lost'); } return reported; });
		await r.queue('B1', target);
		await r.flush();
		await r.flush();
		expect(sent).toHaveLength(2);
		expect(sent[1]).toEqual(sent[0]);
		expect(sent[0]!.runs.map((x) => x.externalId)).toEqual(['B1:build', 'B1:test']);
	});

	it('an installation without the permission, or a refusal, is dropped at once rather than retried', async () => {
		const records = new Map([['B1', record({ outcome: 'built' })]]);
		const needs = reporter(records, async () => ({ outcome: 'needs-permission', detail: 'approve Checks write' }));
		await needs.r.queue('B1', target);
		expect(await needs.r.flush()).toBe(false);
		expect(pending(needs.storage)).toBeUndefined();

		const refused = reporter(records, async () => { throw new CheckRunsRefused('the control plane answered 404'); });
		await refused.r.queue('B1', target);
		expect(await refused.r.flush()).toBe(false);
		expect(refused.sent).toHaveLength(1);
		expect(pending(refused.storage)).toBeUndefined();
	});

	it('a build with no record, or queued past its expiry, is dropped without a send', async () => {
		const { r, sent, storage } = reporter(new Map(), async () => reported);
		await r.queue('B1', target);
		await r.flush();
		expect(sent).toHaveLength(0);
		expect(pending(storage)).toBeUndefined();

		const old = reporter(new Map([['B1', record()]]), async () => reported);
		await old.storage.put(`${CHECK_RUNS_PREFIX}B1`, { buildId: 'B1', target, queuedAt: now.getTime() - 4 * 60 * 60_000, tries: 0 });
		await old.r.flush();
		expect(old.sent).toHaveLength(0);
	});
});

/**
 * A project's own checks in the platform build (#2956): what its package.json asks for, the
 * verdict the version records, and the sentence a failing or overlong check stops the release with.
 * The container is faked by its exit codes; the wiring into the agent is pinned off the source, as
 * surface-refusal.test.ts does.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { versionOrigin } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { BuildLog, errorDetail } from '../src/build-log.js';
import { BUILD_COMMAND_TIMEOUT_MS, BuildLifetimeExpired } from '../src/build-queue.js';
import {
	CHECK_MARGIN_MS,
	checkCommand,
	PROJECT_CHECK_LIMIT_MS,
	ProjectCheckFailed,
	projectChecksPlan,
	runProjectChecks,
} from '../src/project-checks.js';

const pkg = (checks: unknown, scripts: Record<string, string> = {}) => JSON.stringify({ name: 'desk', scripts, substrat: { slug: 'desk', checks } });
const ALL = { typecheck: 'tsc --noEmit', test: 'vitest run', 'lint:boundaries': 'substrat-boundary-lint', build: 'tsc' };
const DIR = '/build/source/apps/desk';
const T0 = 1_000_000;

/** A container that answers each check by name, and a clock each check moves on by `ms`. */
function container(exits: Record<string, number>, ms = 1000) {
	let t = T0;
	const ran: string[] = [];
	return {
		ran,
		now: () => t,
		exec: async (command: string) => {
			const script = /pnpm run \W*([\w:]+)/.exec(command)![1]!;
			ran.push(script);
			t += ms;
			return { exitCode: exits[script] ?? 0 };
		},
	};
}

describe('a project that asks for its checks', () => {
	it('runs the scripts it declares, in the workflow gate\'s order, and records which ran', async () => {
		const plan = projectChecksPlan(pkg('run', { test: 'vitest run', typecheck: 'tsc --noEmit', build: 'tsc' }));
		expect(plan).toEqual({ kind: 'run', scripts: ['typecheck', 'test'] });
		const box = container({});
		const verdict = await runProjectChecks(plan, { dir: DIR, deadline: T0 + 45 * 60_000, exec: box.exec, now: box.now });
		expect(box.ran).toEqual(['typecheck', 'test']);
		expect(verdict).toEqual({ status: 'passed', ran: ['typecheck', 'test'] });
		expect(versionOrigin.parse({ source: 'cli', gate: 'passed', checks: verdict }).checks).toEqual(verdict);
	});

	it('records `none` when the package declares none of the three, and runs nothing', async () => {
		const box = container({});
		expect(await runProjectChecks(projectChecksPlan(pkg('run', { build: 'tsc' })), { dir: DIR, deadline: T0, exec: box.exec, now: box.now }))
			.toEqual({ status: 'none' });
		expect(box.ran).toEqual([]);
	});

	it('runs each as the build user in the package directory, under a timeout below the sandbox command\'s cap', () => {
		expect(PROJECT_CHECK_LIMIT_MS).toBe(BUILD_COMMAND_TIMEOUT_MS - CHECK_MARGIN_MS);
		expect(checkCommand(DIR, 'lint:boundaries', PROJECT_CHECK_LIMIT_MS))
			.toBe(`su -s /bin/sh substrat-build -c 'cd '"'"'${DIR}'"'"' && timeout -k 10s 540s pnpm run '"'"'lint:boundaries'"'"''`);
	});
});

describe('a check that does not pass', () => {
	it('stops the release at the first failing script, names it, and keeps its output on the record', async () => {
		const box = container({ test: 1 });
		const failed = await runProjectChecks(projectChecksPlan(pkg('run', ALL)), { dir: DIR, deadline: T0 + 45 * 60_000, exec: box.exec, now: box.now })
			.catch((e: unknown) => e);
		expect(failed).toBeInstanceOf(ProjectCheckFailed);
		expect((failed as Error).message).toMatch(/^the project's `test` script failed in the platform build \(exit 1\), so the release was stopped/);
		expect(box.ran).toEqual(['typecheck', 'test']);

		const log = new BuildLog('01M6M2KNCVEV3AFPHTAMYRMC1X', 'acme/desk', async () => undefined);
		await log.begin("run the project's checks", { keepOutput: true });
		const sb = log.sandbox({ exec: async () => ({ stdout: '', stderr: 'FAIL test/desk.test.ts > opens a ticket', exitCode: 1 }) } as never);
		await sb.exec('pnpm run test');
		expect(errorDetail(log, (failed as Error).message, failed)).toContain('--- last build output ---\nFAIL test/desk.test.ts > opens a ticket');
	});

	it('that ran past its limit is named with the limit, not as a failure; one that fails fast with 137 is a failure', async () => {
		const slow = container({ typecheck: 124 }, PROJECT_CHECK_LIMIT_MS);
		await expect(runProjectChecks(projectChecksPlan(pkg('run', ALL)), { dir: DIR, deadline: T0 + 45 * 60_000, exec: slow.exec, now: slow.now }))
			.rejects.toThrow("the project's `typecheck` script ran past its 540-second limit in the platform build");
		const killed = container({ typecheck: 137 }, 1000);
		await expect(runProjectChecks(projectChecksPlan(pkg('run', ALL)), { dir: DIR, deadline: T0 + 45 * 60_000, exec: killed.exec, now: killed.now }))
			.rejects.toThrow('failed in the platform build (exit 137)');
	});

	it('gets only what is left of the build, and none once that is spent', async () => {
		const box = container({ test: 124 }, 4 * 60_000);
		// 6 minutes left: typecheck takes 4, leaving test 2 minutes less the margin.
		await expect(runProjectChecks(projectChecksPlan(pkg('run', ALL)), { dir: DIR, deadline: T0 + 6 * 60_000, exec: box.exec, now: box.now }))
			.rejects.toThrow('ran past its 60-second limit');
		const late = container({});
		await expect(runProjectChecks(projectChecksPlan(pkg('run', ALL)), { dir: DIR, deadline: T0 + CHECK_MARGIN_MS, exec: late.exec, now: late.now }))
			.rejects.toBeInstanceOf(BuildLifetimeExpired);
		expect(late.ran).toEqual([]);
	});
});

describe('a project that does not ask', () => {
	it('records an explicit skip with its reason and runs nothing; says nothing when it declares nothing', async () => {
		const box = container({});
		const skip = projectChecksPlan(pkg({ skip: '  the tests need a database; our workflow runs them ' }, ALL));
		expect(await runProjectChecks(skip, { dir: DIR, deadline: T0, exec: box.exec, now: box.now }))
			.toEqual({ status: 'skipped', reason: 'the tests need a database; our workflow runs them' });
		expect(await runProjectChecks(projectChecksPlan(JSON.stringify({ scripts: ALL })), { dir: DIR, deadline: T0, exec: box.exec, now: box.now })).toBeUndefined();
		expect(projectChecksPlan(null)).toEqual({ kind: 'off' });
		expect(box.ran).toEqual([]);
	});

	it('is refused, not read as off, when the declaration is not understood', () => {
		for (const declared of [true, 'yes', { skip: '' }, { skip: 'x', run: true }]) {
			expect(() => projectChecksPlan(pkg(declared, ALL))).toThrow(/`substrat\.checks` is not understood/);
		}
	});
});

describe('the build', () => {
	it('reads the plan before the project\'s code runs, runs the checks after the runner and before the release is collected, and owns the verdict', () => {
		const agent = readFileSync(fileURLToPath(new URL('../src/agent.ts', import.meta.url)), 'utf8');
		const at = (s: string) => {
			const i = agent.indexOf(s);
			expect(i, s).toBeGreaterThan(-1);
			return i;
		};
		expect(at('projectChecksPlan(')).toBeLessThan(at("await log.begin('install and build'"));
		expect(at('await checkedExec(sb, SEAL_RELEASE)')).toBeGreaterThan(at('surfaceRefusalIn('));
		expect(at('await runProjectChecks(')).toBeLessThan(at('await collectRelease('));
		expect(agent).toContain("form.set('origin', JSON.stringify({ ...origin, gate, checks, packages }));");
	});
});

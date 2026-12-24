/**
 * A release refused for its reviewed surface (D-76, #3623) is answered with the build runner's
 * sentence, not the tail of the install. The runner and the agent run in different places (the
 * container and the Durable Object), so the hand-over is driven directly here and its wiring is
 * pinned off the source, as build-log.test.ts does.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BuildLog, errorDetail } from '../src/build-log.js';
import { SURFACE_REFUSAL_MAX, SURFACE_REFUSAL_PATH, surfaceRefusalIn } from '../src/surface-refusal.js';

const ID = '01M6M2KNCVEV3AFPHTAMYRMC1X';
const SENTENCE = "the release's reviewed surface is not what its source emits (D-76). PERMISSIONS.md is not what the source emits, first at line 3.";

describe('a surface refusal', () => {
	it('is the sentence the runner left, named by its build and step and without the output tail, or nothing', async () => {
		const refused = await surfaceRefusalIn(async (path) => (path === SURFACE_REFUSAL_PATH ? `${SENTENCE}\n` : ''));
		const log = new BuildLog(ID, 'acme/desk', async () => undefined);
		await log.begin('install and build', { keepOutput: true });
		expect(errorDetail(log, refused!.message, refused)).toBe(`${SENTENCE} (build ${ID}, step "install and build")`);

		expect(await surfaceRefusalIn(async () => { throw new Error('no such file'); })).toBeNull();
		expect((await surfaceRefusalIn(async () => 'x'.repeat(SURFACE_REFUSAL_MAX + 10)))!.message).toHaveLength(SURFACE_REFUSAL_MAX + 1);
	});

	it('is judged before the release is assembled, and answered as a refusal', () => {
		const read = (f: string) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), 'utf8');
		const runner = read('build-runner.ts');
		expect(runner.indexOf('checkSurface(dir, committedRevision(dir))')).toBeGreaterThan(runner.indexOf("'run', 'build'"));
		expect(runner.indexOf('process.exit(SURFACE_REFUSED_EXIT)')).toBeLessThan(runner.indexOf('await buildRelease('));
		// A declared worker entry is judged the same way and refuses through the same hand-over (#3525).
		const entry = runner.indexOf('await entryVerdict(dir, committedRevision(dir), {');
		expect(entry).toBeGreaterThan(runner.indexOf("'run', 'build'"));
		// Told what the agent's switches say, each only from its own field of the request (RFC §6.4).
		expect(runner).toContain('scopeFacets: input.scopeFacets === true, routesFacets: input.routesFacets === true, platformHost: input.platformHost === true,');
		expect(entry).toBeLessThan(runner.indexOf('process.exit(SURFACE_REFUSED_EXIT)'));
		// So is a declared browser client (D-95).
		const client = runner.indexOf('await clientVerdict(dir, committedRevision(dir))');
		expect(client).toBeGreaterThan(entry);
		expect(client).toBeLessThan(runner.indexOf('process.exit(SURFACE_REFUSED_EXIT)'));
		const agent = read('agent.ts');
		expect(agent).toContain('throw (await surfaceRefusalIn((path) => checkedExec(sb, `cat ${shellQuote(path)}`))) ?? failed;');
		expect(agent.indexOf('if (error instanceof SurfaceRefused) return refuse(422, `platform build refused the release: ${detail}`);'))
			.toBeLessThan(agent.indexOf('if (error instanceof SourceBuildError) return refuse(422'));
	});
});

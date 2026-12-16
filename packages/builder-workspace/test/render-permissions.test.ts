/**
 * The studio renders PERMISSIONS.md after a turn so the human sees a diff to review,
 * instead of the later `--check` reporting drift. The surface depends on the
 * operations' declared checks, which live in `spec/model.ts` — so a turn that
 * changes only the model must render too. The emitter is intercepted at the
 * Workspace seam (counted, never executed), so the test stays offline and fast.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalWorkspace } from '../src/local.js';
import { ensureVerticalRepo, runTurn } from '../src/turn.js';
import type { ExecOptions, ExecResult } from '../src/workspace.js';

const PROJECT = '.builder/projects/x';

class EmitterSpyWorkspace extends LocalWorkspace {
	renders = 0;
	override async exec(cmd: string, opts?: ExecOptions): Promise<ExecResult> {
		if (cmd.includes('permission-diff')) {
			this.renders += 1;
			return { stdout: '', stderr: '', exitCode: 0 };
		}
		return super.exec(cmd, opts);
	}
}

describe('rendering PERMISSIONS.md after a turn', () => {
	// Both turns run real Git status and commit commands. The original fixture took
	// up to 1.21 s on green CI runs and hit the 5 s limit on a busy main runner.
	it('renders when only spec/model.ts changed, and not when nothing it depends on did', async ({ onTestFinished }) => {
		const root = await mkdtemp(join(tmpdir(), 'builder-render-'));
		onTestFinished(() => rm(root, { recursive: true, force: true }));
		const ws = new EmitterSpyWorkspace({ root });
		await ws.writeFile('tools/permission-diff.mts', '// stub\n');
		await ws.writeFile(
			`${PROJECT}/package.json`,
			JSON.stringify({ name: 'x', private: true, substrat: { permissions: 'src/provision.ts' } }),
		);
		await ws.writeFile(`${PROJECT}/PERMISSIONS.md`, 'rendered\n');
		await ws.writeFile(`${PROJECT}/spec/model.ts`, 'export const model = 0;\n');
		await ws.mkdir(`${PROJECT}/node_modules`, { recursive: true });
		// Commit the fixture at repo creation. A seed turn would install dependencies
		// because it sees a new package.json, even with node_modules present.
		await ensureVerticalRepo(ws, PROJECT);

		await ws.writeFile(`${PROJECT}/notes.md`, 'unrelated\n');
		await runTurn(ws, { verticalDir: PROJECT, message: 'notes', gates: [] });
		expect(ws.renders).toBe(0);

		await ws.writeFile(`${PROJECT}/spec/model.ts`, 'export const model = 1;\n');
		await runTurn(ws, { verticalDir: PROJECT, message: 'model', gates: [] });
		expect(ws.renders).toBe(1);
		await ws.dispose();
	}, 20_000);
});

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalWorkspace } from '@substrat-run/builder-workspace';
import { describe, expect, it } from 'vitest';
import { BUILDER_PROJECT_DIR, HIDDEN_FROM_A_BUILD, openReferences } from '../src/reference.js';

describe('the template reference', () => {
	it('carries the project files a scaffold computes, beside what the directory holds', async () => {
		const root = await mkdtemp(join(tmpdir(), 'builder-reference-'));
		await writeFile(join(root, 'pnpm-workspace.yaml'), 'allowBuilds: {}\n');
		const { template, todo } = openReferences((_dir, id) => new LocalWorkspace({ root, id }));

		const manifest = JSON.parse(await template!.readFile('package.json')) as { dependencies: Record<string, string> };
		expect(manifest.dependencies['@substrat-run/kernel']).toMatch(/^\^\d+\.\d+\.\d+$/);
		expect(await template!.readFile('./tsconfig.json')).toContain('NodeNext');
		expect(await template!.readFile('pnpm-workspace.yaml')).toBe('allowBuilds: {}\n');
		expect(await template!.listFiles('.')).toEqual(expect.arrayContaining(['pnpm-workspace.yaml', 'package.json', 'tsconfig.json', 'vitest.config.ts']));
		// copy_reference reads a listing that throws as "this is a file".
		await expect(template!.listFiles('package.json')).rejects.toThrow();
		await expect(todo!.readFile('package.json')).rejects.toThrow();
	});

	it("serves the builder's own worker and local server", async () => {
		const root = await mkdtemp(join(tmpdir(), 'builder-reference-'));
		for (const dir of ['template/src', 'project/src']) await mkdir(join(root, dir), { recursive: true });
		await writeFile(join(root, 'template/src/worker.generated.ts'), 'generated\n');
		await writeFile(join(root, 'template/src/entry-routes.ts'), 'routes\n');
		await writeFile(join(root, 'template/src/module.ts'), 'module\n');
		await writeFile(join(root, 'project/src/worker.ts'), 'generic\n');
		await writeFile(join(root, 'project/src/server.ts'), 'server\n');
		await mkdir(join(root, 'template/.substrat'), { recursive: true });
		await writeFile(join(root, 'template/AGENTS.md'), 'scaffold rules\n');
		await writeFile(join(root, 'template/.substrat/playbook.md'), 'scaffold flow\n');
		const { template } = openReferences((dir, id) => new LocalWorkspace({ root: join(root, dir === BUILDER_PROJECT_DIR ? 'project' : 'template'), id }));

		expect(await template!.readFile('src/worker.ts')).toBe('generic\n');
		expect(await template!.readFile('src/server.ts')).toBe('server\n');
		expect((await template!.listFiles('src')).sort()).toEqual(['module.ts', 'server.ts', 'worker.ts']);
		expect(await template!.exists('src/worker.generated.ts')).toBe(false);
		await expect(template!.readFile('src/entry-routes.ts')).rejects.toThrow();
		// The scaffold's instruction layer describes the generated entry's workflow, which a build does not have.
		expect(await template!.listFiles('.')).not.toEqual(expect.arrayContaining(['AGENTS.md']));
		expect(await template!.listFiles('.')).not.toContain('.substrat/');
		await expect(template!.readFile('.substrat/playbook.md')).rejects.toThrow();
		await expect(template!.listFiles('.substrat')).rejects.toThrow();
		const manifest = JSON.parse(await template!.readFile('package.json')) as {
			scripts: Record<string, string>;
			substrat: { entry?: unknown; runtimeNeeds: { entry: string } };
		};
		expect(manifest.scripts.server).toBe('tsx src/server.ts');
		expect(manifest.substrat.runtimeNeeds.entry).toBe('src/worker.ts');
		expect(manifest.substrat.entry).toBeUndefined();
		expect(JSON.parse(await template!.readFile('tsconfig.json')).exclude).toEqual(['src/worker.ts']);
	});

	describe('what a build is not shown (#3524, restored by #3591)', () => {
		const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

		it('is exactly the generated entry, its routes and the scaffold instruction layer, each still in the template', () => {
			expect(HIDDEN_FROM_A_BUILD).toEqual({
				files: ['src/worker.generated.ts', 'src/entry-routes.ts', 'AGENTS.md', 'CLAUDE.md'],
				dirs: ['.substrat', '.claude', '.cursor', '.opencode'],
			});
			for (const path of [...HIDDEN_FROM_A_BUILD.files, ...HIDDEN_FROM_A_BUILD.dirs]) {
				expect(statSync(join(ROOT, 'packages/create-substrat/template', path)), path).toBeTruthy();
			}
		});

		it('is named nowhere in the builder, its skills or its evals but the reviewed mentions below', () => {
			// A mention of one of these paths that is not the template's instruction layer, with why.
			const REVIEWED: Record<string, number> = {
				'apps/builder/src/agent.ts': 1, // the image's own `.claude/skills/`, where the builder's skills live
				'apps/builder/src/claude-code.ts': 1, // the repo CLAUDE.md a Claude Code build is started without
				'apps/builder/src/project-path.ts': 1, // a path-escape example reaching the repo's CLAUDE.md
				'apps/builder/src/skills.ts': 1, // why skills are loaded, not found by listing the repo's .claude/
				'apps/builder/evals/todo/golden/PERMISSIONS.md': 1, // the generated header citing this repo's CLAUDE.md
				'apps/builder/quality/battery/guard-test.mjs': 2, // the operator's ~/.claude/CLAUDE.md, refused by the guard
				'apps/builder/quality/battery/run-agent.mjs': 1, // no CLAUDE.md from the operator's machine
				'packages/builder-generator/src/events.ts': 1, // the human checkpoints this repo's CLAUDE.md names
			};
			const roots = ['apps/builder/src', 'apps/builder/skills', 'apps/builder/evals', 'apps/builder/quality', 'apps/builder/web/src', 'packages/builder-generator/src', 'packages/builder-workspace/src'];
			const mention = /AGENTS\.md|CLAUDE\.md|(?<![\w-])\.substrat(?=[/'"`\s)]|$)|\.claude\/|\.cursor\/|\.opencode\b/g;
			const walk = (dir: string): string[] =>
				readdirSync(dir).flatMap((name) => {
					const path = join(dir, name);
					if (name === 'node_modules' || name === 'dist') return [];
					return statSync(path).isDirectory() ? walk(path) : [path];
				});
			const found: Record<string, number> = {};
			for (const root of roots) {
				for (const file of walk(join(ROOT, root))) {
					const rel = relative(ROOT, file).split('\\').join('/');
					if (rel === 'apps/builder/src/reference.ts') continue; // where the set is declared
					const count = (readFileSync(file, 'utf8').match(mention) ?? []).length;
					if (count) found[rel] = count;
				}
			}
			expect(found).toEqual(REVIEWED);
		});
	});
});

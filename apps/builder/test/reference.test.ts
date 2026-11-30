import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalWorkspace } from '@substrat-run/builder-workspace';
import { describe, expect, it } from 'vitest';
import { BUILDER_PROJECT_DIR, openReferences } from '../src/reference.js';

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

	it("serves a build the builder's generic worker, never the template's generated entry", async () => {
		const root = await mkdtemp(join(tmpdir(), 'builder-reference-'));
		for (const dir of ['template/src', 'project/src']) await mkdir(join(root, dir), { recursive: true });
		await writeFile(join(root, 'template/src/worker.generated.ts'), 'generated\n');
		await writeFile(join(root, 'template/src/entry-routes.ts'), 'routes\n');
		await writeFile(join(root, 'template/src/module.ts'), 'module\n');
		await writeFile(join(root, 'project/src/worker.ts'), 'generic\n');
		await mkdir(join(root, 'template/.substrat'), { recursive: true });
		await writeFile(join(root, 'template/AGENTS.md'), 'scaffold rules\n');
		await writeFile(join(root, 'template/.substrat/playbook.md'), 'scaffold flow\n');
		const { template } = openReferences((dir, id) => new LocalWorkspace({ root: join(root, dir === BUILDER_PROJECT_DIR ? 'project' : 'template'), id }));

		expect(await template!.readFile('src/worker.ts')).toBe('generic\n');
		expect((await template!.listFiles('src')).sort()).toEqual(['module.ts', 'worker.ts']);
		expect(await template!.exists('src/worker.generated.ts')).toBe(false);
		await expect(template!.readFile('src/entry-routes.ts')).rejects.toThrow();
		// The scaffold's instruction layer describes the generated entry's workflow, which a build does not have.
		expect(await template!.listFiles('.')).not.toEqual(expect.arrayContaining(['AGENTS.md']));
		expect(await template!.listFiles('.')).not.toContain('.substrat/');
		await expect(template!.readFile('.substrat/playbook.md')).rejects.toThrow();
		await expect(template!.listFiles('.substrat')).rejects.toThrow();
		const manifest = JSON.parse(await template!.readFile('package.json')) as { substrat: { entry?: unknown; runtimeNeeds: { entry: string } } };
		expect(manifest.substrat.runtimeNeeds.entry).toBe('src/worker.ts');
		expect(manifest.substrat.entry).toBeUndefined();
		expect(JSON.parse(await template!.readFile('tsconfig.json')).exclude).toEqual(['src/worker.ts']);
	});
});

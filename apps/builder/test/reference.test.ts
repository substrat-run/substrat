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

	it("serves the builder's local server beside the template's generated entry and instruction layer", async () => {
		const root = await mkdtemp(join(tmpdir(), 'builder-reference-'));
		for (const dir of ['template/src', 'project/src']) await mkdir(join(root, dir), { recursive: true });
		await writeFile(join(root, 'template/src/worker.generated.ts'), 'generated\n');
		await writeFile(join(root, 'template/src/entry-routes.ts'), 'routes\n');
		await writeFile(join(root, 'template/src/module.ts'), 'module\n');
		await writeFile(join(root, 'project/src/server.ts'), 'server\n');
		await mkdir(join(root, 'template/.substrat'), { recursive: true });
		await writeFile(join(root, 'template/AGENTS.md'), 'scaffold rules\n');
		await writeFile(join(root, 'template/.substrat/playbook.md'), 'scaffold flow\n');
		const { template } = openReferences((dir, id) => new LocalWorkspace({ root: join(root, dir === BUILDER_PROJECT_DIR ? 'project' : 'template'), id }));

		expect(await template!.readFile('src/server.ts')).toBe('server\n');
		expect((await template!.listFiles('src')).sort()).toEqual(['entry-routes.ts', 'module.ts', 'server.ts', 'worker.generated.ts']);
		expect(await template!.exists('src/worker.ts')).toBe(false);
		// What the generated entry's workflow is taught in is true for a build again (#3591).
		expect(await template!.listFiles('.')).toEqual(expect.arrayContaining(['AGENTS.md', '.substrat/']));
		expect(await template!.readFile('.substrat/playbook.md')).toBe('scaffold flow\n');
		const manifest = JSON.parse(await template!.readFile('package.json')) as {
			scripts: Record<string, string>;
			substrat: { entry?: unknown; runtimeNeeds: { entry: string } };
		};
		expect(manifest.scripts.server).toBe('tsx src/server.ts');
		// Generated, from a declaration the host writes once the build has decided what it names.
		expect(manifest.substrat.runtimeNeeds.entry).toBe('src/worker.generated.ts');
		expect(manifest.substrat.entry).toBeUndefined();
		expect(JSON.parse(await template!.readFile('tsconfig.json')).exclude).toEqual(['src/worker.generated.ts', 'src/entry-routes.ts', 'src/door.ts']);
	});
});

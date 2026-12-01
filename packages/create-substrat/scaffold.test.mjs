import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PACKAGE_MANAGER } from './project-files.js';

test('scaffold emits the pnpm build policy, pins the pnpm it holds for, names itself in its entry, and carries its surface', () => {
  const parent = mkdtempSync(join(tmpdir(), 'create-substrat-'));
  const project = join(parent, 'project');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./index.js', import.meta.url)), project]);
    assert.equal(
      readFileSync(join(project, 'pnpm-workspace.yaml'), 'utf8').replace(/\r\n/g, '\n'),
      'allowBuilds:\n  esbuild: false\n  workerd: false\n',
    );
    assert.equal(JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).packageManager, PACKAGE_MANAGER);
    // The generated entry names the project, as `substrat entry` renders it from the package name.
    assert.match(readFileSync(join(project, 'src', 'worker.generated.ts'), 'utf8'), /^ \* project's worker entry:/m);
    // The reviewed surface the platform's build re-emits (D-76): the template's, the heading named for
    // the project, the one line `renderPermissionsMd` puts the package name in.
    // Read as LF: a Windows checkout holds the template, and so the scaffold, with CRLF.
    const lf = (text) => text.replace(/\r\n/g, '\n');
    const template = (file) => lf(readFileSync(fileURLToPath(new URL(`./template/${file}`, import.meta.url)), 'utf8'));
    assert.equal(lf(readFileSync(join(project, 'model.json'), 'utf8')), template('model.json'));
    const ours = lf(readFileSync(join(project, 'PERMISSIONS.md'), 'utf8')).split('\n');
    const theirs = template('PERMISSIONS.md').split('\n');
    assert.deepEqual(
      ours.flatMap((line, i) => (line === theirs[i] ? [] : [[line, theirs[i]]])),
      [['# Permission snapshot — project', '# Permission snapshot — bikeshop']],
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

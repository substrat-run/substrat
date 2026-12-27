import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

const scaffold = (argv) => {
  const parent = mkdtempSync(join(tmpdir(), 'create-substrat-'));
  const project = join(parent, 'my-app');
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./index.js', import.meta.url)), ...argv(project)], { encoding: 'utf8' });
  return { parent, project, run };
};
const lf = (text) => text.replace(/\r\n/g, '\n');

test('--template blank writes the app with no sample and no engine, named for the project, in either argument order', () => {
  for (const argv of [(p) => [p, '--template', 'blank'], (p) => ['--template=blank', p]]) {
    const { parent, project, run } = scaffold(argv);
    try {
      assert.equal(run.status, 0, run.stderr);
      const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
      assert.equal(pkg.name, 'my-app');
      assert.deepEqual(Object.keys(pkg.dependencies).filter((d) => d.includes('engine-') || d.includes('attachment')), []);
      // The slug is the only key the app declares (#2388), in the manifest, the provision list and the module id.
      const manifest = readFileSync(join(project, 'src', 'manifest.ts'), 'utf8');
      assert.match(manifest, /id: 'my-app'/);
      assert.match(manifest, /entitlementKey: 'my-app'/);
      assert.match(readFileSync(join(project, 'src', 'provision.ts'), 'utf8'), /ENTITLEMENT_KEYS = \['my-app'\]/);
      assert.match(readFileSync(join(project, 'src', 'worker.generated.ts'), 'utf8'), /^ \* my-app's worker entry:/m);
      assert.match(lf(readFileSync(join(project, 'PERMISSIONS.md'), 'utf8')), /^# Permission snapshot — my-app$/m);
      // Nothing of the shop is left, and what the sample shares is still there.
      for (const gone of ['spec', 'test/portal-shape.test.ts', 'test/entities.test.ts', 'test/invoke-route.test.ts']) {
        assert.equal(existsSync(join(project, gone)), false, gone);
      }
      for (const kept of ['AGENTS.md', '.substrat/playbook.md', 'test/setup.ts', 'test/sql-limits.test.ts', 'src/worker.generated.ts', 'model.json']) {
        assert.equal(existsSync(join(project, kept)), true, kept);
      }
      assert.doesNotMatch(readFileSync(join(project, 'test', 'scenario.test.ts'), 'utf8'), /shop|bike/i);
      assert.doesNotMatch(readdirSync(join(project, 'src')).join(' '), /shop|bike/i);
      assert.doesNotMatch(readFileSync(join(project, 'README.md'), 'utf8'), /bike-repair shop \(a/);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }
});

test('a template or an option that does not exist is refused, and the default is the sample', () => {
  for (const argv of [(p) => [p, '--template', 'nope'], (p) => [p, '--template'], (p) => [p, '--tempalte', 'blank'], (p) => [p, 'second']]) {
    const { parent, project, run } = scaffold(argv);
    try {
      assert.equal(run.status, 1);
      assert.equal(existsSync(project), false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }
  const { parent, project, run } = scaffold((p) => [p]);
  try {
    assert.equal(run.status, 0, run.stderr);
    assert.equal(existsSync(join(project, 'test', 'scenario.test.ts')), true);
    assert.equal(JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).dependencies['@substrat-run/engine-workorder'] !== undefined, true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

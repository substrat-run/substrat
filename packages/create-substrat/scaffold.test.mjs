import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PACKAGE_MANAGER, TEMPLATES, packageJson } from './project-files.js';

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
      assert.deepEqual(Object.keys(pkg.dependencies).filter((d) => d.includes('engine-')), []);
      assert.ok(pkg.dependencies['@substrat-run/attachment-extractors'], 'the generated entry imports it');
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

// A sign-in that seats nobody ends on the door's own no-access page, unless the door module opts out
// with `noAccessPage: false`; and `/api/me` tells signed out from signed in without access (`unbound`).
// Every template ships both, so a new app of either kind shows a person with no seat who they are.
test('every template scaffolds an app whose door shows a sign-in with no seat, and tells it apart in /api/me', () => {
  for (const template of Object.keys(TEMPLATES)) {
    const { parent, project, run } = scaffold((p) => [p, '--template', template]);
    try {
      assert.equal(run.status, 0, run.stderr);
      const door = readFileSync(join(project, 'src', 'door.ts'), 'utf8');
      assert.match(door, /unbound: true/, template);
      assert.doesNotMatch(door, /^\s*noAccessPage\s*:/m, template); // an option line, not the comment that explains it
      assert.equal(JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).substrat.entry.door, 'src/door.ts', template);
      // Read as LF: a Windows checkout holds the template, and so the scaffold, with CRLF.
      const entry = lf(readFileSync(join(project, 'src', 'worker.generated.ts'), 'utf8'));
      assert.match(entry, /import \{ DOOR \} from '\.\/door\.js';/, template);
      assert.match(entry, /workerDoor<Env>\(\{\n  \.\.\.\(DOOR satisfies EntryDoor\),/, template);
      assert.doesNotMatch(entry, /noAccessPage/, template);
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

// Every tool that reads the template reads `templates()` / `TEMPLATE_LIST` in tools/template-sync.mjs, so a
// template added to the list is covered by all of them (#4590). A tool that still writes the template's
// path itself would cover the sample and forget the next one: this finds it. The ones listed read the
// sample's own files for a reason that is not "which templates are there", and each says which.
test('no tool names the template directory itself, but those that read one file of it', () => {
  const reads = {
    'agent-rules-emit.mts': "the sample's AGENTS.md is the one copy of the rules, which every template shares",
    'concept-lint.mts': 'the scaffold constant: its Decisions log wording rule, for the template with a concept',
    'concept-lint.test.mts': 'the same, in its test',
    'playbook-sync.mts': "the sample's playbook is the one copy, which every template shares",
    'launch-emit.mts': "the sample's .claude/launch.json is the one copy, which every template shares",
    'plugin-emit.mts': "the sample's session-start hook is the one copy, which every template shares",
    'problem-refusals.test.mjs': 'a route file of the sample, read as a fixture',
    'scaffold-check.mjs': 'a message about where a repair belongs, and the registry install of the default scaffold',
    'skill-paths.mjs': 'a path a skill cites, checked to exist',
    'template-sync.mjs': 'the list itself',
  };
  const tools = fileURLToPath(new URL('../../tools/', import.meta.url));
  const named = readdirSync(tools)
    .filter((f) => /\.(m?js|mts|ts|json)$/.test(f) && f !== 'playbook-sync.json')
    .filter((f) => /create-substrat['"`]?\s*,\s*['"`]template|create-substrat\/template/.test(readFileSync(join(tools, f), 'utf8')));
  assert.deepEqual(
    named.filter((f) => !(f in reads)),
    [],
    'a tool names packages/create-substrat/template itself: loop over templates() or TEMPLATE_LIST from tools/template-sync.mjs instead, or add it to `reads` here with the reason',
  );
  assert.deepEqual(Object.keys(reads).filter((f) => !named.includes(f)), [], 'a tool listed in `reads` no longer names the template: remove it from the list');
});

// What a real scaffold installs is what its own package.json declares, and nothing in this repository sees
// that: the template is compiled inside a workspace member that holds every package the sample uses. So each
// template's sources, tests and generated entry are judged against the package.json `packageJson` writes
// for it, which is the one a project gets: an import of a package it does not declare fails the scaffold's
// own typecheck, `substrat serve` and push (the blank's entry imports the attachment extractors, #5564).
test('every package a template imports is one its package.json declares', () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const [kind, { dir }] of Object.entries(TEMPLATES)) {
    const root = fileURLToPath(new URL(`./${dir}/`, import.meta.url));
    const pkg = JSON.parse(packageJson('x', kind));
    const declared = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]);
    const imported = new Set();
    for (const file of ['src', 'test'].flatMap((d) => walk(join(root, d)).filter((f) => /\.ts$/.test(f)))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (spec.startsWith('.') || spec.startsWith('node:')) continue;
        imported.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
      }
    }
    // The blank shares the sample's two test files, which import only what the blank declares too.
    assert.deepEqual([...imported].filter((name) => !declared.has(name)), [], `${kind}: imported and not declared`);
  }
});

test('a directory that already holds files keeps them, and a bare `--` or a repeated --template is read as it should be', () => {
  const parent = mkdtempSync(join(tmpdir(), 'create-substrat-'));
  const project = join(parent, 'existing');
  try {
    mkdirSync(join(project, 'src'), { recursive: true });
    mkdirSync(join(project, 'spec'), { recursive: true });
    writeFileSync(join(project, 'src', 'own.ts'), 'export const mine = 1;\n');
    writeFileSync(join(project, 'spec', 'mine.md'), 'mine\n');
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./index.js', import.meta.url)), '--', project, '--template', 'blank'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(project, 'src', 'own.ts'), 'utf8'), 'export const mine = 1;\n');
    assert.equal(readFileSync(join(project, 'spec', 'mine.md'), 'utf8'), 'mine\n');
    assert.equal(existsSync(join(project, 'src', 'entities.ts')), true);
    assert.equal(existsSync(join(project, 'src', 'bikes.ts')), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
  const { parent: p2, run } = scaffold((p) => [p, '--template', 'blank', '--template=sample']);
  try {
    assert.equal(run.status, 1);
    assert.match(run.stderr, /twice/);
  } finally {
    rmSync(p2, { recursive: true, force: true });
  }
});

// The other half of the test above: a tool that is meant to read every template must still read the list.
// One that stopped (a path written back in, or the loop dropped) would check the sample and say nothing.
test('each tool that reads every template reads the list', () => {
  const tools = fileURLToPath(new URL('../../tools/', import.meta.url));
  const readers = [
    'boundary-lint.mjs',
    'entry-emit.mts',
    'host-permissions.mjs',
    'invocation-log.mjs',
    'model-diff.mts',
    'package-registrations.mts',
    'permission-diff.mts',
    'schedule-sweeper.mts',
    'worker-entries.mjs',
  ];
  for (const file of readers) {
    const text = readFileSync(join(tools, file), 'utf8');
    assert.match(text, /\b(templates\(\)|TEMPLATE_LIST)/, `${file} no longer reads the template list`);
    assert.match(text, /from '\.\/template-sync\.mjs'|import\('\.\/template-sync\.mjs'\)/, `${file} no longer imports tools/template-sync.mjs`);
  }
});
